import { makeStyles } from '@material-ui/core';
import logo from './logo-full.svg';

const useStyles = makeStyles({
  img: {
    display: 'block',
    width: 'auto',
    height: 56,
  },
});

export const LogoFull = () => {
  const classes = useStyles();

  // Decorative: the link around it is labelled "Home".
  return <img className={classes.img} src={logo} alt="" />;
};
